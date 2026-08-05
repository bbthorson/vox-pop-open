import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('react', async () => {
    // React.cache is request-scoped in RSC. In a vitest process there is no
    // render boundary, so `cache(fn)` collapses to a plain memoized call —
    // which is still the right behavior for this test's purposes: within
    // one describe block, all withTiming calls share one render ID.
    return {
        cache: <T extends (...args: unknown[]) => unknown>(fn: T): T => {
            let cached: { value: unknown } | undefined;
            return ((...args: unknown[]) => {
                if (!cached) cached = { value: fn(...args) };
                return cached.value;
            }) as T;
        },
    };
});

// vi.mock factories are hoisted to the top of the file, so any shared
// state (like mockLoggerInfo) must be declared via vi.hoisted() to be
// available when the factory runs.
const { mockLoggerInfo } = vi.hoisted(() => ({ mockLoggerInfo: vi.fn() }));
vi.mock('./logger', async () => {
    const { loggerMock } = await import('./test/logger-mock');
    // Only `info` is asserted on here (the timing line); the rest of the pino
    // surface comes from the shared helper so it can't drift.
    return {
        default: { ...loggerMock(), info: mockLoggerInfo },
        correlationId: () => 'test-render-id',
    };
});

import { withTiming, setRouteResolver } from './server-proxy-timing';
import { resetRuntimeRegistry } from './runtime-registry';

describe('withTiming', () => {
    beforeEach(() => {
        mockLoggerInfo.mockClear();
        // The route label comes from a registered resolver rather than a direct
        // `next/headers` read, so this module no longer needs Next present at
        // all. apps/web registers the real one (reading the `x-pathname` header
        // its middleware injects) from its instrumentation hook.
        setRouteResolver(() => '/test-route');
    });

    it('logs method name, duration, ok status, and renderId on success', async () => {
        const inner = vi.fn().mockResolvedValue('result');
        const wrapped = withTiming('test.method', inner);

        const result = await wrapped('arg1', 2);

        expect(result).toBe('result');
        expect(inner).toHaveBeenCalledWith('arg1', 2);
        expect(mockLoggerInfo).toHaveBeenCalledTimes(1);
        const [meta, prefix] = mockLoggerInfo.mock.calls[0];
        expect(prefix).toBe('[serverProxy]');
        expect(meta).toMatchObject({
            method: 'test.method',
            status: 'ok',
            renderId: 'test-render-id',
            route: '/test-route',
        });
        expect(typeof meta.durationMs).toBe('number');
        expect(meta.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('logs error status and re-throws when the wrapped fn rejects', async () => {
        const boom = new Error('boom');
        const inner = vi.fn().mockRejectedValue(boom);
        const wrapped = withTiming('test.failing', inner);

        await expect(wrapped()).rejects.toBe(boom);
        expect(mockLoggerInfo).toHaveBeenCalledTimes(1);
        const [meta] = mockLoggerInfo.mock.calls[0];
        expect(meta.method).toBe('test.failing');
        expect(meta.status).toBe('error');
    });

    it('falls back to route "unknown" when the resolver throws', async () => {
        setRouteResolver(() => {
            throw new Error('no request context');
        });
        // `getRoute` is memoized by the fake `cache` above, so force a fresh
        // module instance rather than fighting the memo.
        vi.resetModules();
        const fresh = await import('./server-proxy-timing');
        fresh.setRouteResolver(() => {
            throw new Error('no request context');
        });

        await fresh.withTiming('test.throwing-resolver', async () => 'ok')();

        const [meta] = mockLoggerInfo.mock.calls[0];
        expect(meta.route).toBe('unknown');
    });

    it('falls back to route "unknown" when no resolver is registered', async () => {
        // The apps/public case: Astro on Workers has no `next/headers` and
        // registers nothing, so timing logs must still emit rather than throw.
        //
        // `vi.resetModules()` alone no longer clears the resolver: it lives on a
        // globalThis registry so that registration crosses webpack bundles in a
        // Next production build (see runtime-registry.ts — a module-level `let`
        // caused the 2026-08-05 dashboard lockout). Surviving a module reset is
        // the point of that design, so unregistering is now explicit.
        resetRuntimeRegistry();
        vi.resetModules();
        const fresh = await import('./server-proxy-timing');

        await fresh.withTiming('test.no-resolver', async () => 'ok')();

        const [meta] = mockLoggerInfo.mock.calls[0];
        expect(meta.route).toBe('unknown');
        expect(meta.status).toBe('ok');
    });

    it('preserves typing so wrapped fn keeps its original signature', async () => {
        // Compile-time check: the wrapper is invoked with typed args and
        // returns a typed result. If this file compiles, the generic
        // parameters are flowing correctly.
        const typedFn = (n: number): Promise<string> => Promise.resolve(`got ${n}`);
        const wrapped = withTiming('typed', typedFn);
        const out = await wrapped(42);
        expect(out).toBe('got 42');
    });
});
