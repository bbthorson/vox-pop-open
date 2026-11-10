import { describe, it, expect } from 'vitest';
import { resolveApiUrl } from './app';

describe('resolveApiUrl', () => {
    it('uses the configured origin, without a trailing slash', () => {
        expect(resolveApiUrl('https://api.voxpop.audio/', false)).toBe('https://api.voxpop.audio');
        expect(resolveApiUrl('http://192.168.1.10:8091', true)).toBe('http://192.168.1.10:8091');
    });

    it('falls back to the local BFF in development only', () => {
        expect(resolveApiUrl(undefined, true)).toBe('http://localhost:8091');
        expect(resolveApiUrl('', true)).toBe('http://localhost:8091');
    });

    it.each([undefined, '', '   '])('throws in a release build when the variable is %j', (raw) => {
        expect(() => resolveApiUrl(raw, false)).toThrow(/EXPO_PUBLIC_API_URL/);
    });
});
