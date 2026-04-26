import { describe, it, expect } from 'vitest';
import { resolveBase } from './client';

describe('resolveBase', () => {
    it('returns the relative /api/v1 path when NEXT_PUBLIC_CORE_API_BASE_URL is undefined', () => {
        expect(resolveBase(undefined)).toBe('/api/v1');
    });

    it('treats an empty-string env var as unset (relative path)', () => {
        expect(resolveBase('')).toBe('/api/v1');
    });

    it('prepends a configured core-api origin to /api/v1', () => {
        expect(resolveBase('https://core.example.com')).toBe(
            'https://core.example.com/api/v1',
        );
    });

    it('does not strip a trailing path from the env var (caller-error documentation)', () => {
        // Documents current behavior: callers should set the bare host,
        // not include /api/v1 themselves. If this assertion ever fails, it
        // means resolveBase grew normalization logic — update the apphosting
        // comment block in lockstep.
        expect(resolveBase('https://core.example.com/api/v1')).toBe(
            'https://core.example.com/api/v1/api/v1',
        );
    });
});
