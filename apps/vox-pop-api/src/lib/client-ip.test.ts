import { describe, it, expect, afterEach } from 'vitest';
import { extractClientIp } from './client-ip.js';

/**
 * `extractClientIp` contract: an IPv4/IPv6 literal, or `'unknown'`. Never
 * arbitrary header text — the return value becomes a rate-limit bucket key and
 * an `ipHash` input.
 *
 * Chains below use the App Hosting shape the default `TRUSTED_PROXY_HOPS` (2)
 * is calibrated against: `<client>, <GCLB>, <GFE>`.
 */

const GCLB = '35.219.200.199';
const GFE = '192.178.13.7';

/**
 * Build an XFF chain with `entries` to the left of the two Google hops, wrapped
 * in a Request — `extractClientIp` takes the whole request now, so that it can
 * choose between `CF-Connecting-IP` and `X-Forwarded-For` itself rather than
 * having one of them picked for it at the call site.
 *
 * `chain()` with no entries is a chain of the two edge hops alone, which is
 * what a request that never carried a client entry looks like.
 */
const chain = (...entries: string[]) =>
    req({ 'x-forwarded-for': [...entries, GCLB, GFE].join(', ') });

/** A Request carrying exactly the given headers. */
function req(headers: Record<string, string>): Request {
    return new Request('https://api.voxpop.audio/api/v1/prompts', { headers });
}

afterEach(() => {
    delete process.env.CLIENT_IP_SOURCE;
});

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
        expect(extractClientIp(req({ 'x-forwarded-for': '203.0.113.5' }))).toBe('unknown');
        expect(extractClientIp(req({}))).toBe('unknown');
        expect(extractClientIp(req({ 'x-forwarded-for': '' }))).toBe('unknown');
    });
});

describe('extractClientIp — rejects non-addresses', () => {
    // The regression driving this: junk reaching the rate-limit key (a slash,
    // under the store the limiter used at the time) made the store throw. The
    // rate limiter reads that as a systemic failure and five of them trip the
    // circuit breaker, disabling rate limiting service-wide. Collapsing to
    // 'unknown' keeps the request in a real, rate-limited bucket.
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

/**
 * The Cloudflare path — absent until 2026-08-21, which is the whole bug.
 *
 * The BFF moved to a Worker in #912. The Cloudflare edge sends no
 * `X-Forwarded-For` whatsoever, so the XFF-only reader returned `'unknown'` for
 * every request on the service, and `'unknown'` is a real bucket: one shared
 * `write` limit of 10 per 15 minutes for every user on the platform. Publishing
 * a prompt 429'd on the first attempt of a session.
 */
describe('extractClientIp — CLIENT_IP_SOURCE=cf', () => {
    it('reads CF-Connecting-IP', () => {
        process.env.CLIENT_IP_SOURCE = 'cf';
        expect(extractClientIp(req({ 'cf-connecting-ip': '203.0.113.5' }))).toBe('203.0.113.5');
    });

    it('ignores X-Forwarded-For entirely — the edge sets CF-Connecting-IP and overwrites it', () => {
        process.env.CLIENT_IP_SOURCE = 'cf';
        // A client that forges XFF gets nothing: on this path the header is
        // never read, so there is no chain to walk and no hop count to fool.
        const r = req({
            'cf-connecting-ip': '203.0.113.5',
            'x-forwarded-for': '1.1.1.1, 2.2.2.2, 3.3.3.3',
        });
        expect(extractClientIp(r)).toBe('203.0.113.5');
    });

    it('applies the same literal/routable contract as the XFF path', () => {
        process.env.CLIENT_IP_SOURCE = 'cf';
        expect(extractClientIp(req({ 'cf-connecting-ip': 'evil/../../foo' }))).toBe('unknown');
        expect(extractClientIp(req({ 'cf-connecting-ip': '127.0.0.1' }))).toBe('unknown');
        expect(extractClientIp(req({ 'cf-connecting-ip': '::ffff:203.0.113.7' }))).toBe('203.0.113.7');
    });

    it('returns unknown when the header is missing, rather than falling back to XFF', () => {
        // Falling back would be a bypass on any ingress reachable without
        // traversing the Cloudflare edge: the attacker supplies the XFF chain.
        process.env.CLIENT_IP_SOURCE = 'cf';
        expect(extractClientIp(req({ 'x-forwarded-for': `203.0.113.5, ${GCLB}, ${GFE}` }))).toBe('unknown');
    });

    it('keeps the XFF path when the var is unset or typo\'d', () => {
        expect(extractClientIp(chain('203.0.113.5'))).toBe('203.0.113.5');
        process.env.CLIENT_IP_SOURCE = 'CF';
        expect(extractClientIp(chain('203.0.113.5'))).toBe('203.0.113.5');
        expect(extractClientIp(req({ 'cf-connecting-ip': '198.51.100.9' }))).toBe('unknown');
    });
});

/**
 * The regression this whole change exists to prevent, stated as the behaviour a
 * reader would check first: a Cloudflare-shaped request must not collapse into
 * the shared bucket.
 */
describe('extractClientIp — a Cloudflare-shaped request', () => {
    it('resolves to a real address instead of the shared unknown bucket', () => {
        process.env.CLIENT_IP_SOURCE = 'cf';
        // Exactly what a live `wrangler tail` capture showed on 2026-08-10:
        // CF-Connecting-IP present, X-Forwarded-For absent.
        const cloudflare = req({ 'cf-connecting-ip': '71.246.108.43' });
        expect(extractClientIp(cloudflare)).toBe('71.246.108.43');
    });

    it('collapses to unknown without the flag — which is why the var is required, not optional', () => {
        const cloudflare = req({ 'cf-connecting-ip': '71.246.108.43' });
        expect(extractClientIp(cloudflare)).toBe('unknown');
    });
});
