/**
 * Regression cover for the 2026-08-05 dashboard lockout.
 *
 * apps/web registers its route + bearer-token resolvers once from
 * `instrumentation.ts`, and every RSC render reads them back. Those two things
 * run in DIFFERENT webpack bundles in a Next production build (verified: the
 * compiled `server-proxy-http` module appeared in `instrumentation.js`,
 * `edge-instrumentation.js`, and the `chunks/*.js` the dashboard page loads), so
 * a module-level `let` is not shared between them. Registration silently no-op'd
 * for the reader, `resolveBearerToken()` returned its anonymous default, and every
 * authenticated upstream call went out with no `Authorization` header.
 *
 * `vi.resetModules()` + a re-import is the closest a unit test gets to "a second
 * bundle's copy of this module": it produces a genuinely separate module
 * instance, which is exactly what the old code could not survive. These tests
 * fail against the module-level-`let` implementation and pass against the
 * globalThis-backed one.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { runtimeRegistry, resetRuntimeRegistry } from './runtime-registry';

describe('runtimeRegistry', () => {
    beforeEach(() => {
        resetRuntimeRegistry();
        vi.resetModules();
    });

    it('shares one registry object across independent module instances', async () => {
        vi.resetModules();
        const instanceA = await import('./runtime-registry');
        vi.resetModules();
        const instanceB = await import('./runtime-registry');

        // Two separate module instances — this is the bundle-duplication the
        // production build produces.
        expect(instanceA).not.toBe(instanceB);

        // …but they must resolve to the SAME state object.
        expect(instanceA.runtimeRegistry()).toBe(instanceB.runtimeRegistry());
    });

    it('makes a resolver registered through one instance visible to another', async () => {
        vi.resetModules();
        const registrar = await import('./runtime-registry');
        vi.resetModules();
        const reader = await import('./runtime-registry');

        const resolver = () => 'token-from-instrumentation';
        registrar.runtimeRegistry().bearerTokenResolver = resolver;

        expect(reader.runtimeRegistry().bearerTokenResolver).toBe(resolver);
    });

    it('returns the same live object on repeated calls', () => {
        const first = runtimeRegistry();
        first.routeResolver = () => '/dashboard';

        expect(runtimeRegistry()).toBe(first);
        expect(runtimeRegistry().routeResolver?.()).toBe('/dashboard');
    });

    it('starts empty, so an app that registers nothing reads anonymously', () => {
        // apps/public relies on this: no resolver means anonymous, not an error.
        expect(runtimeRegistry().bearerTokenResolver).toBeUndefined();
        expect(runtimeRegistry().routeResolver).toBeUndefined();
    });

    it('resetRuntimeRegistry clears previously registered resolvers', () => {
        runtimeRegistry().bearerTokenResolver = () => 'stale';
        resetRuntimeRegistry();

        expect(runtimeRegistry().bearerTokenResolver).toBeUndefined();
    });
});
