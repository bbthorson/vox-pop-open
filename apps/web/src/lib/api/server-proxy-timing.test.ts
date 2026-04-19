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

// `next/headers` is only available inside a Next request context. In
// vitest we return a fake async `headers()` whose Map-like result yields
// a known pathname, so the route label is deterministic.
vi.mock('next/headers', () => ({
    headers: async () => new Map([['x-pathname', '/test-route']]),
}));

// vi.mock factories are hoisted to the top of the file, so any shared
// state (like mockLoggerInfo) must be declared via vi.hoisted() to be
// available when the factory runs.
const { mockLoggerInfo } = vi.hoisted(() => ({ mockLoggerInfo: vi.fn() }));
vi.mock('@/lib/logger', () => ({
    default: {
        info: mockLoggerInfo,
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
    correlationId: () => 'test-render-id',
}));

import { withTiming } from './server-proxy-timing';

describe('withTiming', () => {
    beforeEach(() => {
        mockLoggerInfo.mockClear();
    });

    it('logs method name, duration, ok status, and renderId on success', async () => {
        const inner = vi.fn().mockResolvedValue('result');
        const wrapped = withTiming('test.method', inner);

        const result = await wrapped('arg1', 2);

        expect(result).toBe('result');
        expect(inner).toHaveBeenCalledWith('arg1', 2);
        expect(mockLoggerInfo).toHaveBeenCalledTimes(1);
        const [prefix, meta] = mockLoggerInfo.mock.calls[0];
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
        const [, meta] = mockLoggerInfo.mock.calls[0];
        expect(meta.method).toBe('test.failing');
        expect(meta.status).toBe('error');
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
