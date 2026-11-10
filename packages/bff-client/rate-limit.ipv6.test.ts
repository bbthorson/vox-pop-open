import { describe, it, expect } from 'vitest';
import { rateLimitIpKey } from './rate-limit';

/**
 * The apps/web copy of the /64 bucketing. It must agree with the BFF's
 * (`apps/vox-pop-api/src/lib/client-ip.ipv6.test.ts` pins the same values):
 * both build keys for one store.
 */
describe('rateLimitIpKey', () => {
    it('leaves an IPv4 address and `unknown` alone', () => {
        expect(rateLimitIpKey('203.0.113.7')).toBe('203.0.113.7');
        expect(rateLimitIpKey('unknown')).toBe('unknown');
    });

    it('puts every address in one /64 into one bucket', () => {
        expect(rateLimitIpKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::');
        expect(rateLimitIpKey('2001:0db8:0001:0002::1')).toBe('2001:db8:1:2::');
        expect(rateLimitIpKey('2001:db8::1')).toBe('2001:db8:0:0::');
    });

    it('keeps neighbouring /64s apart', () => {
        expect(rateLimitIpKey('2001:db8:1:2::1')).not.toBe(rateLimitIpKey('2001:db8:1:3::1'));
    });

    it.each(['2001:db8::1::2', '1:2:3:4:5:6:7', '2001:db8:12345::1'])('collapses the malformed address %s to `unknown`', (ip) => {
        expect(rateLimitIpKey(ip)).toBe('unknown');
    });
});
