import { describe, it, expect } from 'vitest';
import { resolveBase, isSameOriginPath } from './client';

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

describe('isSameOriginPath', () => {
    // /auth/session must always be same-origin (per-origin cookie, see
    // specs/auth-architecture.md § Cross-Origin Topology). Other paths flip
    // with NEXT_PUBLIC_CORE_API_BASE_URL.

    it('returns true for the exact /auth/session path', () => {
        expect(isSameOriginPath('/auth/session')).toBe(true);
    });

    it('returns true for /auth/session sub-paths (future-proof)', () => {
        expect(isSameOriginPath('/auth/session/refresh')).toBe(true);
    });

    it('returns true when the path carries a query string', () => {
        // Defensive — no caller passes a query today, but the cookie
        // contract must hold even if one ever does.
        expect(isSameOriginPath('/auth/session?refresh=true')).toBe(true);
    });

    it('returns true when the path carries a URL fragment', () => {
        expect(isSameOriginPath('/auth/session#hash')).toBe(true);
    });

    it('returns false for paths that share a prefix but are not subpaths', () => {
        // /auth/session-other is a sibling, not a subpath. Match must be
        // segment-aware, not naive startsWith.
        expect(isSameOriginPath('/auth/session-other')).toBe(false);
    });

    it('returns false for unrelated auth paths', () => {
        expect(isSameOriginPath('/auth/login')).toBe(false);
    });

    it('returns false for non-auth paths that get cross-origin treatment', () => {
        expect(isSameOriginPath('/users/me')).toBe(false);
        expect(isSameOriginPath('/users/switch-org')).toBe(false);
        expect(isSameOriginPath('/replies')).toBe(false);
    });

    it('returns false for the empty string', () => {
        expect(isSameOriginPath('')).toBe(false);
    });

    // IVR (call-forwarding, phone-lookup) intentionally stays apps/web-only;
    // atproto isn't ported to core-api yet. All three families must resolve
    // same-origin even when the rest of the client points at core-api.
    it('returns true for /users/me/call-forwarding (and verify sub-route)', () => {
        expect(isSameOriginPath('/users/me/call-forwarding')).toBe(true);
        expect(isSameOriginPath('/users/me/call-forwarding/verify')).toBe(true);
    });

    it('returns true for /users/me/phone-lookup with a query string', () => {
        expect(isSameOriginPath('/users/me/phone-lookup?phone=%2B15555550100')).toBe(true);
    });

    it('returns true for /atproto sub-routes', () => {
        expect(isSameOriginPath('/atproto/authorize')).toBe(true);
        expect(isSameOriginPath('/atproto/disconnect')).toBe(true);
    });

    it('does not falsely match siblings of the new carve-outs', () => {
        // Guards against naive startsWith — /users/me/phone (no -lookup)
        // and /atproto-foo are not in the carve-out.
        expect(isSameOriginPath('/users/me/phone')).toBe(false);
        expect(isSameOriginPath('/atproto-public')).toBe(false);
    });
});
