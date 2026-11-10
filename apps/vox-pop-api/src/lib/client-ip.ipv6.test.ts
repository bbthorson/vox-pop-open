import { describe, it, expect } from 'vitest';
import { rateLimitIpKey } from './client-ip.js';

/**
 * Rate-limit keys bucket IPv6 by /64. A v6 subscriber holds at least a /64, so
 * a key on the full address is a limit the client resets by picking a new
 * source address.
 */
describe('rateLimitIpKey', () => {
    it('leaves an IPv4 address and `unknown` alone', () => {
        expect(rateLimitIpKey('203.0.113.7')).toBe('203.0.113.7');
        expect(rateLimitIpKey('unknown')).toBe('unknown');
    });

    it('puts every address in one /64 into one bucket', () => {
        const a = rateLimitIpKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
        const b = rateLimitIpKey('2001:db8:1:2::1');
        const c = rateLimitIpKey('2001:0db8:0001:0002:ffff:ffff:ffff:ffff');
        expect(a).toBe('2001:db8:1:2::');
        expect(b).toBe(a);
        expect(c).toBe(a);
    });

    it('keeps neighbouring /64s apart', () => {
        expect(rateLimitIpKey('2001:db8:1:2::1')).not.toBe(rateLimitIpKey('2001:db8:1:3::1'));
    });

    it.each([
        ['2001:db8::1', '2001:db8:0:0::'],
        ['2606:4700::', '2606:4700:0:0::'],
        ['::2001:db8:1', '0:0:0:0::'],
        ['2001:db8:1:2:3:4:5::', '2001:db8:1:2::'],
    ])('expands the elided groups of %s', (ip, key) => {
        expect(rateLimitIpKey(ip)).toBe(key);
    });

    it.each(['2001:db8::1::2', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '2001:db8:12345::1', '1:2:3:4:5:6:7:8::'])(
        'collapses the malformed address %s to the shared `unknown` bucket',
        (ip) => {
            expect(rateLimitIpKey(ip)).toBe('unknown');
        },
    );

    it('never puts a slash in the key', () => {
        expect(rateLimitIpKey('2001:db8:1:2::1')).not.toContain('/');
    });
});
